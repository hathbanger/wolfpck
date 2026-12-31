import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { commandPolicy, offlinePolicy, serenaPolicy } from '../runtime/sandbox.ts'
import { run } from '../runtime/toolkit/coding/local.ts'
import { engineerPolicy } from '../server/console/engineer.ts'
import { macService } from './fixtures/mac-service.ts'
import { tempDir } from './fixtures/pack.ts'

const options = { skip: process.platform !== 'darwin', timeout: 90_000 }

test('sandboxed code cannot get a macOS service outside the sandbox to act for it', options, async (t) => {
  const root = realpathSync(tempDir(t)),
    scratch = realpathSync(tempDir(t)),
    outside = realpathSync(tempDir(t))
  const service = await macService(t, root, join(outside, 'acted'))
  const command = (readOnly: boolean, network: boolean) =>
    commandPolicy(service.program, scratch, { root, excluded: [], readOnly }, network)
  assert.equal(await service.answers(), true, 'the service itself works')
  for (const [name, policy] of Object.entries({
    online: command(false, true),
    offline: command(false, false),
    'read-only': command(true, true),
    'console engineer': engineerPolicy(root, scratch, join(root, '.git')),
    'symbol search': serenaPolicy(scratch, [root, '/System', '/usr', '/dev']),
    scanner: offlinePolicy,
  }))
    assert.equal(await service.answers(policy), false, name)
})

test('online commands keep the macOS services for name lookup, certificates and file watching', options, async (t) => {
  const root = realpathSync(tempDir(t)),
    scratch = realpathSync(tempDir(t))
  const service = await macService(t, root, join(scratch, 'acted'))
  const online = commandPolicy(service.program, scratch, { root, excluded: [] }, true)
  const needed = [
    'com.apple.SystemConfiguration.DNSConfiguration',
    'com.apple.SystemConfiguration.configd',
    'com.apple.TrustEvaluationAgent',
    'com.apple.FSEvents',
  ]
  assert.equal(service.find(online, needed), '1111')

  const node = realpathSync(process.execPath)
  const watch = `const fs=require('node:fs');fs.mkdirSync('src/deep',{recursive:true})
    const done=(said)=>{console.log(said);process.exit()}
    fs.watch('src',{recursive:true},(_,name)=>{if(String(name).endsWith('page.ts'))done('saw it')}).on('error',e=>done(e.code))
    let n=0;setInterval(()=>fs.writeFileSync('src/deep/page.ts',String(n++)),200);setTimeout(()=>done('nothing'),15000)`
  const install = `(allow file-read* file-map-executable process-exec (subpath ${JSON.stringify(dirname(dirname(node)))}))`
  const policy = commandPolicy(node, scratch, { root, excluded: [] }, true) + install
  const seen = spawnSync('/usr/bin/sandbox-exec', ['-p', policy, node, '-e', watch], {
    cwd: root,
    env: { HOME: scratch, TMPDIR: scratch, PATH: '/usr/bin:/bin' },
    encoding: 'utf8',
    timeout: 30_000,
  })
  assert.equal(seen.stdout.trim(), 'saw it', seen.stderr)
})

test('the scanner gets the public certificates without the keychain service', options, async (t) => {
  const dir = realpathSync(tempDir(t))
  const service = await macService(t, dir, join(dir, 'acted'))
  assert.equal(service.find(offlinePolicy, ['com.apple.SecurityServer']), '0')
  const shown = await run(
    '/bin/sh',
    ['-c', 'grep -q CERTIFICATE "$SSL_CERT_FILE" && echo readable'],
    dir,
    t.signal,
    true,
  )
  assert.equal(shown.stdout.trim(), 'readable', shown.stderr)
})
