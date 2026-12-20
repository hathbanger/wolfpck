import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

test('provisioned Mac notification signing uses the profile-authorized certificate fingerprint', { skip: process.platform !== 'darwin' }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-test-mac-signing-'))
  const previousProfile = process.env.WOLFPACK_MAC_PROVISION_PROFILE
  t.after(() => {
    t.mock.restoreAll()
    syncBuiltinESMExports()
    if (previousProfile === undefined) delete process.env.WOLFPACK_MAC_PROVISION_PROFILE
    else process.env.WOLFPACK_MAC_PROVISION_PROFILE = previousProfile
    rmSync(dir, { recursive: true, force: true })
  })
  const bundle = join(dir, 'Wolfpack.app')
  const resources = join(bundle, 'Contents', 'Resources')
  mkdirSync(join(resources, 'app', '.build', 'native'), { recursive: true })
  writeFileSync(join(resources, 'app', '.build', 'native', 'notification-communication.node'), '')
  const profile = join(dir, 'profile')
  writeFileSync(profile, 'synthetic profile')
  process.env.WOLFPACK_MAC_PROVISION_PROFILE = profile

  const cert = join(dir, 'cert.der')
  childProcess.execFileSync('/usr/bin/openssl', ['req', '-new', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=Wolfpack fixture/OU=TESTTEAM01', '-keyout', join(dir, 'key.pem'), '-outform', 'DER', '-out', cert], { stdio: 'ignore' })
  const certificate = readFileSync(cert)
  const fingerprint = createHash('sha1').update(certificate).digest('hex').toUpperCase()
  const name = 'Apple Development: Wolfpack fixture'
  const commands: string[][] = []
  const fakeExec = (file: string, args: string[] = []) => {
    if (file.endsWith('/PlistBuddy')) return Buffer.from('INSendMessageIntent')
    if (file.endsWith('/codesign')) { commands.push(args); return Buffer.alloc(0) }
    if (file.endsWith('/security')) {
      if (args[0] === 'cms') return Buffer.from('decoded')
      return `1) ${fingerprint} "${name}"\n1 valid identities found`
    }
    if (file.endsWith('/plutil')) {
      switch (args[1]) {
        case 'ExpirationDate': return '2099-01-01T00:00:00Z'
        case 'Platform': return JSON.stringify(['OSX'])
        case 'Entitlements': return JSON.stringify({
          'com.apple.developer.team-identifier': 'TESTTEAM01',
          'com.apple.application-identifier': 'TESTTEAM01.app.wolfpck.wolfpack',
          'com.apple.developer.usernotifications.communication': true,
        })
        case 'DeveloperCertificates': return `<array><data>${certificate.toString('base64')}</data></array>`
      }
    }
    throw Error(`Unexpected signing command: ${file} ${args.join(' ')}`)
  }
  t.mock.method(childProcess, 'execFileSync', fakeExec as typeof childProcess.execFileSync)
  syncBuiltinESMExports()
  const { signWolfpack } = await import('../scripts/mac-bundle.ts')
  signWolfpack(bundle, name)
  assert.equal(commands.length, 3)
  for (const command of commands) assert.equal(command[command.indexOf('--sign') + 1], fingerprint)
  assert.deepEqual(readFileSync(join(bundle, 'Contents', 'embedded.provisionprofile')), readFileSync(profile))
  commands.length = 0
  delete process.env.WOLFPACK_MAC_PROVISION_PROFILE
  signWolfpack(bundle, name)
  assert.equal(commands.length, 2)
  for (const command of commands) assert.equal(command[command.indexOf('--sign') + 1], name)
})


test('changing the desktop app icon invalidates the signed development Electron cache', async () => {
  const { developmentHostCacheVersion } = await import('../scripts/mac-bundle.ts')
  const oldIcon = Buffer.from('old mark'), newIcon = Buffer.from('new mark')
  const original = developmentHostCacheVersion('44.11.6', oldIcon)
  assert.equal(original, developmentHostCacheVersion('44.11.6', oldIcon))
  assert.notEqual(original, developmentHostCacheVersion('44.11.6', newIcon))
  assert.notEqual(original, developmentHostCacheVersion('44.11.6', oldIcon, 'Apple Development'))
  assert.notEqual(original, developmentHostCacheVersion('44.11.6', oldIcon, '', Buffer.from('profile')))
})
