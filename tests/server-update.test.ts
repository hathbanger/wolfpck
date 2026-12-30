import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { idleCheck, installationHook, serverUpdates } from '../server/update.ts'
import { tempDir } from './fixtures/pack.ts'

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()

function fixture(t: test.TestContext) {
  const dir = tempDir(t, 'wolfpack-update-')
  const origin = join(dir, 'origin.git'), work = join(dir, 'work'), live = join(dir, 'live'), root = join(dir, 'root')
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin)
  git(dir, 'clone', '-q', origin, work)
  writeFileSync(join(work, 'a.txt'), '1')
  git(work, 'add', '.'); git(work, 'commit', '-qm', 'first'); git(work, 'push', '-q', 'origin', 'HEAD:main')
  git(dir, 'clone', '-q', origin, live)
  git(live, 'checkout', '-q', '--detach')
  mkdirSync(join(root, 'packs'), { recursive: true })
  const commit = (file: string, text: string, subject: string) => {
    mkdirSync(dirname(join(work, file)), { recursive: true })
    writeFileSync(join(work, file), text)
    git(work, 'add', '.'); git(work, 'commit', '-qm', subject); git(work, 'push', '-q', 'origin', 'HEAD:main')
    return git(work, 'rev-parse', 'HEAD')
  }
  const drains: string[] = []
  const graces: unknown[] = []
  let restarts = 0
  const colds: boolean[] = []
  const make = (build: [string, string[]] = ['true', []], ready = true, replace?: () => Promise<void>, install: [string, string[]] = ['false', []]) => serverUpdates({
    repo: live, root, supervised: () => true, restart: ({ cold }) => { restarts++; colds.push(cold); return replace?.() }, poll: 5, drainTimeout: 200, build, install,
    command: async (_action, args) => { drains.push(String(args.mode)); if (args.mode === 'begin') graces.push(args.pauseAfter); return { ready, active: ready ? 0 : 1, expires: 1 } },
  })
  return { live, root, commit, make, drains, graces, colds, restarts: () => restarts }
}

test('reports how far the live checkout is behind main and lists the commits', async (t) => {
  const f = fixture(t)
  const u = f.make()
  assert.equal((await u.check()).behind, 0)
  f.commit('b.txt', '2', 'Add b')
  f.commit('c.txt', '3', 'Add c')
  const s = await u.check()
  assert.equal(s.behind, 2)
  assert.equal(s.contained, true)
  assert.deepEqual(s.commits.map(c => c.subject), ['Add c', 'Add b'])
  assert.equal(s.dependencies, false)
})

test('updates through the drain, builds, records the deploy and restarts', async (t) => {
  const f = fixture(t)
  const u = f.make()
  const to = f.commit('b.txt', '2', 'Add b')
  const { status, done } = await u.start()
  assert.equal(status.running?.to, to)
  await done
  await new Promise(r => setTimeout(r, 300))
  assert.equal(git(f.live, 'rev-parse', 'HEAD'), to)
  assert.deepEqual(f.drains, ['begin', 'status'])
  assert.deepEqual(f.graces, [120_000], 'running work gets two minutes before the update pauses it')
  assert.equal(f.restarts(), 1)
  assert.equal(u.status().last?.ok, true)
  assert.equal(JSON.parse(readFileSync(join(f.root, 'server', 'update.json'), 'utf8')).to, to)
  assert.equal(JSON.parse(readFileSync(join(f.root, 'console', 'engineer', 'deploys.jsonl'), 'utf8').trim()).to, to)
})

test('a failed build puts the checkout back and releases the drain', async (t) => {
  const f = fixture(t)
  const from = git(f.live, 'rev-parse', 'HEAD')
  const u = f.make(['sh', ['-c', `n=$(cat .n 2>/dev/null || echo 0); echo $((n+1)) > .n; [ $n -ge 1 ]`]])
  f.commit('b.txt', '2', 'Add b')
  await (await u.start()).done
  assert.equal(git(f.live, 'rev-parse', 'HEAD'), from)
  assert.equal(u.status().last?.ok, false)
  assert.match(u.status().last!.error!, /build failed[\s\S]*back on/)
  assert.deepEqual(f.drains.at(-1), 'cancel')
  assert.equal(f.restarts(), 0)
})

test('a replacement that does not start puts the checkout back, reverses the deploy record and releases the drain', async (t) => {
  const f = fixture(t)
  const from = git(f.live, 'rev-parse', 'HEAD')
  const replacement = Promise.withResolvers<void>()
  const u = f.make(['true', []], true, () => replacement.promise)
  const to = f.commit('b.txt', '2', 'Add b')
  const { done } = await u.start()
  while (f.restarts() === 0) await new Promise(r => setTimeout(r, 10))
  assert.equal(u.status().running?.step, 'Restarting', 'the update stays running until the replacement takes over')
  assert.equal(JSON.parse(readFileSync(join(f.root, 'server', 'update.json'), 'utf8')).ok, true, 'the replacement reads the result')
  replacement.reject(Error('The replacement wolfpackd did not start, so the running one kept serving.'))
  await done
  assert.equal(git(f.live, 'rev-parse', 'HEAD'), from)
  assert.equal(u.status().last?.ok, false)
  assert.match(u.status().last!.error!, /did not start[\s\S]*back on/)
  assert.equal(JSON.parse(readFileSync(join(f.root, 'server', 'update.json'), 'utf8')).ok, false)
  const deploys = readFileSync(join(f.root, 'console', 'engineer', 'deploys.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l))
  assert.deepEqual(deploys.map(d => [d.from, d.to]), [[from, to], [to, from]])
  assert.equal(f.drains.at(-1), 'cancel')
  assert.deepEqual(f.colds, [false])
})

test('an update that changes the supervisor asks for a cold restart', async (t) => {
  const f = fixture(t)
  const u = f.make()
  f.commit('server/supervisor.ts', 'export {}\n', 'Change the supervisor')
  await (await u.start()).done
  assert.equal(u.status().last?.ok, true)
  assert.deepEqual(f.colds, [true])
})

test('runs private/deploy.mjs after the build with the server root, and a failing hook rolls back', async (t) => {
  const f = fixture(t)
  const u = f.make()
  const to = f.commit('private/deploy.mjs', "import { writeFileSync } from 'node:fs'\nwriteFileSync(process.env.WOLFPACK_ROOT + '/hook.txt', 'ran')\n", 'Add deploy hook')
  await (await u.start()).done
  assert.equal(git(f.live, 'rev-parse', 'HEAD'), to)
  assert.equal(readFileSync(join(f.root, 'hook.txt'), 'utf8'), 'ran')
  assert.equal(u.status().last?.ok, true)
  f.commit('private/deploy.mjs', "process.exit(3)\n", 'Break deploy hook')
  await new Promise(r => setTimeout(r, 300))
  const broken = f.make()
  await (await broken.start()).done
  assert.equal(git(f.live, 'rev-parse', 'HEAD'), to)
  assert.match(broken.status().last!.error!, /private\/deploy\.mjs failed/)
  assert.equal(f.drains.at(-1), 'cancel')
})

test('refuses when live has commits main lacks, is dirty or work does not finish', async (t) => {
  const f = fixture(t)
  writeFileSync(join(f.live, 'local.txt'), 'x')
  git(f.live, 'add', '.'); git(f.live, '-c', 'user.name=t', 'commit', '-qm', 'live only')
  f.commit('b.txt', '2', 'Add b')
  await assert.rejects(f.make().start(), /not on origin\/main/)
  git(f.live, 'checkout', '-q', '--detach', 'origin/main~1')
  writeFileSync(join(f.live, 'a.txt'), 'dirty')
  await assert.rejects(f.make().start(), /uncommitted/)
  git(f.live, 'checkout', '-q', '--', 'a.txt')
  git(f.live, 'fetch', '-q', 'origin')
  git(f.live, 'checkout', '-q', '--detach', 'origin/main')
  f.commit('c.txt', '3', 'Add c')
  const before = git(f.live, 'rev-parse', 'HEAD')
  const busy = f.make(['true', []], false)
  await (await busy.start()).done
  assert.match(busy.status().last!.error!, /did not finish in time/)
  assert.equal(git(f.live, 'rev-parse', 'HEAD'), before)
  assert.equal(f.drains.at(-1), 'cancel')
})

test('the idle check names Packs with running work', (t) => {
  const dir = tempDir(t, 'wolfpack-idle-')
  mkdirSync(join(dir, 'p1'))
  const db = new DatabaseSync(join(dir, 'p1', 'state.sqlite'))
  db.exec("create table pack(name text); insert into pack values('Alpha'); create table tasks(state text); insert into tasks values('running'); create table conversation_turns(state text)")
  db.close()
  assert.deepEqual(idleCheck(dir), ['Alpha (1 running)'])
  assert.equal(existsSync(join(dir, 'missing')), false)
})

test('the installation hook runs once per private tree at startup, skips without one and reports failure', (t) => {
  const dir = tempDir(t, 'wolfpack-install-hook-')
  const repo = join(dir, 'repo'), root = join(dir, 'root')
  mkdirSync(join(repo, 'private'), { recursive: true })
  const lines: string[] = []
  assert.equal(installationHook(join(dir, 'none'), root), 'none')
  const save = (body: string) => {
    writeFileSync(join(repo, 'private', 'deploy.mjs'), body)
    git(repo, 'add', '.'); git(repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'hook')
  }
  git(repo, 'init', '-q')
  save("import { appendFileSync } from 'node:fs'\nappendFileSync(process.env.WOLFPACK_ROOT + '/runs', process.env.WOLFPACK_DEPLOY_STARTUP + '\\n')\n")
  mkdirSync(root)
  assert.equal(installationHook(repo, root), 'ran')
  assert.equal(installationHook(repo, root), 'current')
  assert.equal(readFileSync(join(root, 'runs'), 'utf8'), '1\n')
  save('process.exit(2)\n')
  assert.equal(installationHook(repo, root, line => lines.push(line)), 'failed')
  assert.equal(installationHook(repo, root, line => lines.push(line)), 'failed')
  assert.equal(lines.length, 2)
})

test('a root version-only release skips the package install while other package edits need it', async t => {
  const f = fixture(t)
  const manifest = (version: string, dependency = '1.0.0') => JSON.stringify({
    name: 'wolfpack', version, dependencies: { example: dependency }, scripts: { build: 'true' },
  })
  const lock = (version: string, dependency = '1.0.0') => JSON.stringify({
    name: 'wolfpack', version, lockfileVersion: 3, packages: {
      '': { name: 'wolfpack', version, dependencies: { example: dependency } },
      'node_modules/example': { version: dependency, integrity: 'unchanged' },
    },
  })
  f.commit('package.json', manifest('0.1.1'), 'Initial package')
  f.commit('package-lock.json', lock('0.1.1'), 'Initial lock')
  git(f.live, 'fetch', '-q', 'origin')
  git(f.live, 'checkout', '-q', '--detach', 'origin/main')
  f.commit('package.json', manifest('0.2.0'), 'Bump package version')
  const to = f.commit('package-lock.json', lock('0.2.0'), 'Bump root lock version')
  const u = f.make()
  assert.equal((await u.check()).dependencies, false)
  await (await u.start()).done
  assert.equal(git(f.live, 'rev-parse', 'HEAD'), to)
  assert.equal(u.status().last?.ok, true)

  f.commit('package.json', manifest('0.2.1', '2.0.0'), 'Change dependency')
  f.commit('package-lock.json', lock('0.2.1', '2.0.0'), 'Change locked dependency')
  assert.equal((await u.check()).dependencies, true)
})

test('changed packages are installed before the build, and a failure puts the previous ones back', async t => {
  const f = fixture(t)
  f.commit('package-lock.json', '{"packages":"old"}', 'Initial lock')
  git(f.live, 'fetch', '-q', 'origin')
  git(f.live, 'checkout', '-q', '--detach', 'origin/main')
  const from = git(f.live, 'rev-parse', 'HEAD')
  const installed = join(f.live, '..', 'installed'), log = join(f.live, '..', 'log')
  const install: [string, string[]] = ['sh', ['-c', `cp package-lock.json "${installed}" && echo install >> "${log}"`]]
  const build: [string, string[]] = ['sh', ['-c', `cmp package-lock.json "${installed}" && echo build >> "${log}"`]]
  const to = f.commit('package-lock.json', '{"packages":"new"}', 'Bump packages')

  const broken = f.make(['sh', ['-c', 'grep -q old package-lock.json']], true, undefined, install)
  await (await broken.start()).done
  assert.match(broken.status().last!.error!, /build failed[\s\S]*back on/)
  assert.equal(git(f.live, 'rev-parse', 'HEAD'), from)
  assert.match(readFileSync(installed, 'utf8'), /old/)
  assert.equal(f.restarts(), 0)

  const offline = f.make(build, true, undefined, ['sh', ['-c', 'grep -q old package-lock.json']])
  await (await offline.start()).done
  assert.match(offline.status().last!.error!, /Installing packages failed/)
  assert.equal(git(f.live, 'rev-parse', 'HEAD'), from)

  writeFileSync(log, '')
  const u = f.make(build, true, undefined, install)
  await (await u.start()).done
  assert.equal(u.status().last?.ok, true)
  assert.equal(git(f.live, 'rev-parse', 'HEAD'), to)
  assert.equal(readFileSync(log, 'utf8'), 'install\nbuild\n')
  assert.equal(f.restarts(), 1)
})

test('inconsistent release metadata and other manifest or lock changes need a package install', async t => {
  const f = fixture(t)
  const originalManifest = { name: 'wolfpack', version: '0.1.1', scripts: { build: 'true' } }
  const originalLock = {
    name: 'wolfpack', version: '0.1.1', lockfileVersion: 3,
    packages: { '': { name: 'wolfpack', version: '0.1.1' }, 'node_modules/example': { version: '1.0.0', integrity: 'before' } },
  }
  f.commit('package.json', JSON.stringify(originalManifest), 'Initial package')
  f.commit('package-lock.json', JSON.stringify(originalLock), 'Initial lock')
  git(f.live, 'fetch', '-q', 'origin')
  git(f.live, 'checkout', '-q', '--detach', 'origin/main')
  const u = f.make()
  f.commit('package.json', JSON.stringify({...originalManifest, version:'0.2.0'}), 'Only one version changed')
  assert.equal((await u.check()).dependencies, true)
  const nextLock = { ...originalLock, version:'0.2.0', packages:{
    ...originalLock.packages, '': {...originalLock.packages[''], version:'0.2.0'},
  } }
  f.commit('package-lock.json', JSON.stringify(nextLock), 'Consistent version')
  assert.equal((await u.check()).dependencies, false)
  f.commit('package.json', JSON.stringify({...originalManifest, version:'0.2.0', scripts:{build:'other'}}), 'Change build script')
  assert.equal((await u.check()).dependencies, true)
  f.commit('package.json', JSON.stringify({...originalManifest, version:'0.2.0'}), 'Restore build')
  f.commit('package-lock.json', JSON.stringify({...nextLock, packages:{
    ...nextLock.packages, 'node_modules/example':{version:'1.0.0',integrity:'after'},
  }}), 'Change integrity')
  assert.equal((await u.check()).dependencies, true)
  f.commit('package-lock.json', '{malformed', 'Invalid lock')
  assert.equal((await u.check()).dependencies, true)
})

test('an update waits for a Pack’s Oracle that is still answering', async (t) => {
  const f = fixture(t)
  const dir = join(f.root, 'oracles', '22222222-3333-4444-8555-666666666666')
  mkdirSync(dir, { recursive: true })
  const db = new DatabaseSync(join(dir, 'state.sqlite'))
  t.after(() => db.close())
  db.exec("create table pack(name text); create table tasks(state text); insert into tasks values('running'); create table conversation_turns(state text)")
  f.commit('b.txt', '2', 'Add b')
  const waiting = f.make()
  await (await waiting.start()).done
  assert.match(waiting.status().last!.error!, /did not finish in time/)
  assert.equal(f.restarts(), 0)
  db.exec("update tasks set state='completed'")
  const free = f.make()
  await (await free.start()).done
  assert.equal(free.status().last?.ok, true)
})
